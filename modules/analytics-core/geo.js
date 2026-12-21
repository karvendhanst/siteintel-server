import { escapeRegex } from './params.js';

export const KNOWN_VALUE = Object.freeze({ $nin: [null, '', 'Unknown'] });

export const sameText = (value) => ({ $regex: `^${escapeRegex(value)}$`, $options: 'i' });

export const geoMatchOf = ({ countryCode, country, region, city }) => ({
  ...(countryCode ? { countryCode } : country && { country }),
  ...(region && { region: sameText(region) }),
  ...(city && { city: sameText(city) }),
});
