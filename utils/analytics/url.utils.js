export const normalizeUrl = (value) => {
  if (!value) return null;
  try {
    const url = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./i, '');
  } catch {
    return null;
  }
};

export const normalizeHost = (value) => {
  if (!value) return null;
  try {
    const url = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    const parsed = new URL(url);
    return parsed.host.toLowerCase().replace(/^www\./i, '');
  } catch {
    return null;
  }
};

export const normalizeOrigin = (value) => {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.origin;
  } catch {
    return null;
  }
};
