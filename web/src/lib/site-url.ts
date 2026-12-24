export function getSiteUrl(): string | undefined {
  const configuredUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configuredUrl) {
    const url = new URL(configuredUrl);
    if (process.env.NODE_ENV === "production" && url.protocol !== "https:") {
      throw new Error("NEXT_PUBLIC_SITE_URL must use HTTPS in production.");
    }
    return url.origin;
  }

  const deploymentHost = process.env.VERCEL_URL?.trim();
  if (!deploymentHost) return undefined;

  const url = new URL(
    deploymentHost.startsWith("http") ? deploymentHost : `https://${deploymentHost}`,
  );
  return url.origin;
}
