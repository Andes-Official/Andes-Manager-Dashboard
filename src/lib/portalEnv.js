export function isPortalPreviewHost(hostname = typeof window !== "undefined" ? window.location.hostname : "") {
  const host = String(hostname || "").trim().toLowerCase();
  if (!host) return false;
  if (host === "localhost" || host === "127.0.0.1" || host.endsWith(".vercel.app")) return true;
  return host
    .split(".")
    .some((label) => label === "preview" || label.startsWith("preview-") || label.endsWith("-preview"));
}

export function getPortalEnvironment(hostname) {
  return isPortalPreviewHost(hostname) ? "preview" : "production";
}

export function getAdminPortalOrigin(hostname) {
  return isPortalPreviewHost(hostname)
    ? "https://preview.admin.andes.co.in"
    : "https://admin.andes.co.in";
}

export function buildAdminSubscriberUrl({ uid = "", phone = "", name = "", isPass = false } = {}, hostname) {
  const origin = getAdminPortalOrigin(hostname);
  const customerKey = String(uid || phone || name || "").trim();
  const q = customerKey ? `&customer=${encodeURIComponent(customerKey)}` : "";
  if (isPass) {
    return `${origin}/admin/analytics?tab=memberships${q}`;
  }
  return `${origin}/admin/subscriptions?section=subscribers${q}`;
}

export function applyPreviewHeadMeta(baseTitle = "Andes Manager") {
  if (typeof document === "undefined" || !isPortalPreviewHost()) return;
  const current = String(document.title || baseTitle || "").trim();
  if (current && !current.startsWith("[Preview]")) {
    document.title = `[Preview] ${current}`;
  }
  let meta = document.querySelector('meta[name="robots"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.setAttribute("name", "robots");
    document.head.appendChild(meta);
  }
  meta.setAttribute("content", "noindex, nofollow");
}
