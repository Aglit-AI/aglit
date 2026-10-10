import manifestSchema from "../../../../scripts/deploy/customer-installer-manifest.schema.json";

export type CustomerInstaller = {
  kind: "aglit-customer-installer";
  version: string;
  platform: "mac";
  arch: "arm64";
  sourceCommit: string;
  fileName: string;
  sha256: string;
  size: number;
  signed: true;
  notarized: true;
};

/** Release files are untrusted input. Never accept a URL or runtime authority from them. */
export function readCustomerInstaller(
  value: unknown,
  release: unknown,
): CustomerInstaller | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  const schema = manifestSchema as {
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
  if (manifest.fileName !== `Aglit.Customer-${manifest.version}-mac-arm64.dmg`)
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
    metadata.platform !== "mac" ||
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
    matching[0].contentType !== "application/x-apple-diskimage"
  )
    return null;
  return manifest;
}

export function customerReleaseUrl(
  apiBase: string,
  assetName?: string,
  tagName?: string,
): string {
  const base = apiBase.replace(/\/+$/, "") + "/users/me/desktop/customer-releases/mac";
  if (!assetName) return base;
  if (!tagName || !/^v\d+\.\d+\.\d+$/.test(tagName))
    throw new Error("A frozen customer release version is required");
  return base + "/versions/" + encodeURIComponent(tagName) + "/assets/" + encodeURIComponent(assetName);
}
