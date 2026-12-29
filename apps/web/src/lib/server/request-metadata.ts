import 'server-only';
import { clientFields } from '@/api-client/request-metadata';

export type RequestAttributes = Record<string, string | number>;

// The origin can also receive direct traffic. Treat every value as an untrusted
// diagnostic hint. Never use this data to grant access or choose a price.
const locationFields = [
  ['cf-ipcontinent', 'geo.continent.code', /^(AF|AN|AS|EU|NA|OC|SA)$/],
  ['cf-ipcountry', 'geo.country.iso_code', /^[A-Z]{2}$/],
  ['cf-region-code', 'cloudflare.region_code', /^[A-Z0-9-]{1,12}$/i],
  ['cf-region', 'cloudflare.region', /^[\p{L}\p{M}\d .,'’()/-]{1,100}$/u],
  ['cf-ipcity', 'geo.locality.name', /^[\p{L}\p{M}\d .,'’()/-]{1,100}$/u],
  ['cf-metro-code', 'cloudflare.metro_code', /^\d{1,8}$/],
  ['cf-postal-code', 'geo.postal_code', /^[a-z0-9 -]{1,20}$/i],
  ['cf-timezone', 'geo.timezone', /^[a-z][a-z0-9_+.-]*(?:\/[a-z0-9_+.-]+){0,3}$/i],
] as const;

export function requestAttributes(request: Request, route?: string): RequestAttributes {
  const { headers } = request;
  const attributes: RequestAttributes = { 'http.request.method': request.method };
  // Only call sites supply route templates. Never record the URL or a path parameter.
  if (route) attributes['http.route'] = route;
  for (const [header, key, pattern] of Object.values(clientFields)) {
    const value = headers.get(header);
    if (value && pattern.test(value)) attributes[key] = value;
  }
  // Device hints are platform-scoped. Browsers never have a hardware identifier.
  const platform = attributes['app.platform'];
  const device = attributes['leafread.device.id'];
  if (typeof device === 'string') {
    const expected =
      platform === 'ios' ? device.length === 36 : platform === 'android' && device.length <= 16;
    if (expected && !/^[0-]+$/.test(device))
      attributes['leafread.device.id'] = device.toLowerCase();
    else delete attributes['leafread.device.id'];
  }
  if (platform === 'ios' && attributes['device.model.name']) {
    attributes['device.model.identifier'] = attributes['device.model.name'];
    delete attributes['device.model.name'];
  }
  if (!platform) delete attributes['app.installation.id'];
  for (const [header, key, pattern] of locationFields) {
    const value = headers.get(header);
    if (!value || value.length > 300) continue;
    // Some edge values represent UTF-8 place names with percent escapes.
    const place = header === 'cf-region' || header === 'cf-ipcity';
    const text =
      place && value.includes('%') && !value.includes('&')
        ? new URLSearchParams('place=' + value).get('place')
        : value;
    if (text && text.length <= 100 && pattern.test(text)) attributes[key] = text;
    else if (header === 'cf-ipcountry' && value === 'T1') attributes['cloudflare.country'] = value;
  }
  for (const [header, key, limit] of [
    ['cf-iplatitude', 'geo.location.lat', 90],
    ['cf-iplongitude', 'geo.location.lon', 180],
  ] as const) {
    const value = headers.get(header);
    if (value && /^-?\d{1,3}(?:\.\d{1,12})?$/.test(value) && Math.abs(Number(value)) <= limit)
      attributes[key] = Number(value);
  }
  return attributes;
}
